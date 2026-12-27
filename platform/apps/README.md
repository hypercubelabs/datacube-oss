# Minimal applications (DAT-45)

## Analysis interface (DAT-94)

The Apps service accepts `{kind:"analysis",title,widgets:[],cards:[{id,title,kind,query}]}`. Card kinds are `objects`, `aggregate`, `graph`, `path` and `geo`. Queries follow the strict `Analysis*Query` schemas in `contracts/src/workshop.mjs`.

A document can contain up to 50 cards with unique IDs and occupy up to 64 KiB in UTF-8. Cards store configuration only. Results, identities and permissions stay with their owners. Create, edit, get, publish and list use the existing Apps interfaces and tables. `ApplicationVersion.cards` preserves each published version. `GET /v1/apps/{id}/published` resolves the current publication.

The Ontology analysis API uses this service without adding SQL. Sharing still uses `/v1/permissions/app/{id}`.

## Operational Workshop (DAT-94)

The body remains `{kind:"operational",title,widgets}` and also accepts `pages` and `variables`. A page has the shape `{id,title,sections:[{id,title,widgets:[widgetId]}]}`. If supplied, pages must place every widget exactly once. Limits are 20 widgets, 20 pages, 20 sections per page, 50 variables and 64 KiB per Workshop document. Page, section and widget IDs and variable names must each be unique within their own set.

Variables use `{name,kind:"selection",objectType:ResourceRef}` or `{name,kind:"filter",valueType}`. A selection uses a `string` TypedValue containing the object ID. A filter uses its declared type. Each read carries `state:{name:TypedValue}`. Omission or `null` clears a variable. There is no global state, eval, expression or shared cache. Undeclared names and selections of another type are rejected. The owning service reauthorizes the selected object.

| Widget | Configuration and read behavior |
|---|---|
| `object_table` | `query:AnalysisObjectsQuery`, `selectionVariable?` and `filterBindings?`. Returns a page, cursor and authorized count. |
| `property` | `query:{type}`, `property` and `selectionVariable`. Returns only the permitted value and ObjectRef, or an empty result without a selection. |
| `filter` | `query:{type,filters}`, `property`, `variable` and `filterBindings?`. Returns authorized options and counts. |
| `chart` | `query:{type,filters}`, `property`, `chartType:"bar"\|"pie"` and `filterBindings?`. Shows a simple count chart by property. |
| `action_button` | `query:{type}`, Action `definition` pinned to `vN`, `selectionVariable`, `input:ParameterValues` and `inputBindings:[{parameter,variable}]`. Reading confirms access to the definition. |

`filterBindings:[{property,operator,variable}]` adds declarative filters to the fixed query for a combined maximum of eight predicates. The frontend transfers selections and filters between widgets through the next request's state. It keeps runtime values out of the draft. Facets and charts return up to 100 groups and set `partial:true` when more exist.

`POST /v1/apps/{id}/widgets/{widgetId}:read` accepts `{version,cursor,limit,resultId:null,state?}`. Only tables accept a cursor. Every ontology call uses the reader's current identity. App access grants no additional object or column permissions.

`POST /v1/apps/{id}/widgets/{widgetId}/proposals` takes `{version,state}` and requires Idempotency-Key and If-Match for the selected document revision. The server reads the selection through Ontology, builds the current readSet and calls only `ActionsService.createProposal`. It returns 201 with an ActionProposal and proposal ETag. Approval and execution remain with the Actions APIs. Fixed and variable inputs cannot overlap. Replay revalidates app access and retrieves the proposal through the Actions API. The Apps ledger stores only the proposal ID.

App creation publishes a canonical read rule for the creator (`owner-read-app-*`) through the policy API. Replay never recreates a revoked rule. Use `GET/PUT /v1/permissions/app/{id}` exclusively to share, update and revoke access, with its own CAS and idempotency controls. There is no separate ACL.

Run `node --test platform/apps/test/unit/documents.test.ts` and, with disposable PostgreSQL, `node --test --test-concurrency=1 platform/apps/test/pg/workshop.test.ts`. The test uses synthetic data with real PostgreSQL and services. It covers backend behavior only and leaves existing screens and installations unchanged.

## Apps service and routes

`createAppsService` manages operational applications and dashboards in the monolith. The draft is mutable with If-Match. Publication creates a `vN` copy that the database protects against modification and deletion. DAT-45 defines the decision and accompanying additive contract.

| Route | Result |
|---|---|
| `POST /v1/apps` | Creates an `app` asset and draft with Idempotency-Key. Returns 201, ETag and Location. |
| `GET /v1/apps?limit&cursor` | `{items, nextCursor}` containing authorized apps sorted by ID |
| `GET /v1/apps/{id}` | Draft Application metadata |
| `GET /v1/apps/{id}/draft` | Draft document |
| `POST /v1/apps/{id}/draft` | Replaces the draft using Idempotency-Key and If-Match. Returns 201. |
| `POST /v1/apps/{id}/publish` | Publishes without a body using Idempotency-Key and If-Match. Returns 201. |
| `GET /v1/apps/{id}/versions/vN` | Immutable publication |
| `POST /v1/apps/{id}/widgets/{widgetId}:read` | Authorized flat widget page, 200 |
| `POST /v1/apps/{id}/widgets/{widgetId}/runs` | Runs a saved query as the reader with Idempotency-Key and If-Match. Returns 201. |

Every route uses API authentication and a server-resolved identity. `create`, `read`, `write` and `publish` require rules on the `app` resource. Editing and publishing also require read access. App permissions grant no data access. The service rejects app policies with row filters because documents have no row-filter semantics. Missing and denied IDs both return 404. Denials propagate after the transaction to preserve audit records.

### Supported widgets

- `object_list` uses ObjectQuery with no persisted cursor. It targets only `object-type` with fixed filters, selection and order. Authorized ontology interfaces supply the page and count.
- `freshness` uses the same authorized query and returns revision, source and state for each ObjectRecord on the page. An empty page makes no global state claim. It avoids `typeStatus` because that operational interface lacks reader authorization.
- `saved_query_result` uses a `query` reference pinned to a numeric version. The reader explicitly requests a run through the public Queries interface. The link between document, widget, query, run and subject is immutable. Results rechecks policy, sources and expiry on each page. Monitor execution at `/v1/runs/{id}`.

Reads accept `{version, cursor, limit, resultId}`. Objects require a null `resultId`. The `version` options are `draft`, `published` and `vN`. Runs accept `{version, parameters, inputs, budget}`. Results use `{items, nextCursor}` with additional metadata. Module lists omit nested PageInfo. The signed app cursor binds identity, workspace, policy, limit and expiration. Runs retain the original request receipt after draft edits or changes to `published`. Replaying a request never starts another execution. Admission and editing share the application lock.

Apps reads data only through in-process public APIs of the owning services (`OntologyService`, `QueriesService` and `CatalogService.readResult`). The module's SQL touches only its own `aplicacoes` schema. It rejects URLs, arbitrary SQL, internal tables, references to other tenants or workspaces, duplicate widget IDs and saved queries without a pinned version.

### Persistence

`aplicacoes.applications`, `application_versions` and `widget_runs` use FORCE RLS, a NOLOGIN owner without BYPASSRLS and registered concepts. The `app` asset integrates with Foundation search and deletion. Renaming updates the asset and index through the catalog API. Full PostgreSQL backup includes documents and bindings. The asset ledger blocks access to all of them, including replay. Comprehensive physical deletion, retention, GC and full backup and restore verification remain out of scope.

## Focused verification

Run one file at a time. Set `NODE_OPTIONS=--max-old-space-size=384` and point `DATACUBE_TEST_PG_ADMIN_URL` exclusively to a disposable PostgreSQL instance capped at 256 MiB.

```text
node --test --test-concurrency=1 platform/apps/test/pg/objects.test.ts
node --test --test-concurrency=1 platform/apps/test/pg/results.test.ts
node --test --test-concurrency=1 platform/apps/test/pg/http.test.ts
node --test --test-concurrency=1 platform/db/test/unit/migrate.test.ts
```

- Object tests cover queue, count and indicator permissions, pagination and cursors across subjects, new revisions, stale-to-fresh transitions after projection, preserved publications, renamed index entries, tombstones and revocation on replay, tenant isolation, RLS and database immutability.
- Query tests cover ExecutionSpec identity, idempotent receipts after publishing v2 or editing the draft, two real transactions serializing edits and admission, result pages, denial for another reader, run or document, expiration and revocation.
- HTTP tests cover authentication before execution, CAS, idempotency, 201/ETag, flat lists, publication and denial auditing.

The query harness supplies a synthetic attachment to the public commit interface. It omits DuckDB, the dispatcher and the worker. Real engine, UI (DAT-47/50) and installation integration checks remain separate. The tests leave existing installations unchanged. Run only the focused checks on the development machine.
