# @datacube/sdk

The typed TypeScript SDK for the Datacube API follows the naming and behavior of the Databricks SDK (`WorkspaceClient`). It uses native `fetch` in Node.js 24 and has no runtime dependencies. The initial implementation was part of DAT-98, phase E1.

```ts
import { WorkspaceClient } from '@datacube/sdk';

const w = new WorkspaceClient({ profile: 'dev' });             // Or supply host and token
const me = await w.currentUser.me();
for await (const c of w.catalogs.list()) console.log(c.name); // Follows the cursor automatically
await w.catalogs.update('vendas', { description: 'Sales data' }); // Reads the ETag and sends If-Match
```

## Tracking Tess progress

`w.tessAgents.sendMessageStream(agentId, conversationId, prompt, { signal, etag, idempotencyKey })` returns an async iterator of `TessAgentMessageEvent` objects. It emits `progress` with the public execution stage, `message` with the confirmed result, and finally `done`. An HTTP rejection or an `error` event throws a typed error. When an older server returns JSON, the same call produces `message` and `done`.

The SDK never streams individual tokens or retries this POST, even after a 429, a 503, or a disconnection. Aborting cancels both the preliminary ETag lookup and the message transport. Consume events through `done` to distinguish a completed stream from an interrupted one. If a write has an uncertain outcome, check the conversation before sending it again. Cancellation cannot undo committed changes or external charges. Each frame is limited to 1 MiB.

## Configuration and profiles

For each setting (`host` and `token`), explicit arguments take precedence over environment variables, which take precedence over values in the profile file.

| Setting | Argument | Environment variable | Profile or default |
|---|---|---|---|
| Host | `host` | `DATACUBE_HOST` | `host` |
| Token | `token` | `DATACUBE_TOKEN` | `token` |
| Profile | `profile` | `DATACUBE_CONFIG_PROFILE` | Defaults to `DEFAULT` |
| File | `configFile` | `DATACUBE_CONFIG_FILE` | Defaults to `~/.datacubecfg` |

The configuration file uses INI syntax (`[DEFAULT]`, `[dev]`, `host = ...`, `token = ...`). `w.config.sources` reports the source of each value. `saveProfile()` restricts access to the owner with mode 0600. On Windows it uses `icacls` to disable inheritance and grant access only to the current user. Use a personal access token (`dcpat.…`) issued through the Datacube interface.

## Behavior

- Typed errors expose `status`, `code`, and `requestId` from the server response. All extend `DatacubeError`. The types are `NotFound` (404), `PermissionDenied` (403), `Unauthenticated` (401), `Conflict` (409), `PreconditionFailed` (412), `QuotaExceeded` (429), `Unavailable` (503), and `InvalidArgument` (400/422).
- The SDK retries 429 and 503 responses with increasing delays and honors `Retry-After`. It never retries other 4xx responses.
- Each write carries an SDK-generated `Idempotency-Key` that stays the same across retries.
- Writes that require `If-Match` accept an `etag`. If you omit it, the SDK fetches the current ETag with a GET before writing.
- List methods return async iterators. `limit` sets the page size and `maxItems` caps the total number of items.
- `Waiter.wait({ timeoutMs })` polls until a terminal state is reached. The E2 execution services use this method.
- The SDK sends `User-Agent: datacube-sdk-ts/<version>`. The CLI appends `datacube-cli/<version>`.
- Logs, errors, and descriptions show only the masked token `dcpat.…<last 4>`, using `maskToken` and `redact`.

## Output field names

Responses and CLI output with `-o json` use the Datacube API's camelCase names (`ownerSubjectId`, `nextRunAt`). Their Databricks equivalents use snake_case (`owner_user_name`, `next_run_time`). The CLI accepts snake_case keys in `--json` input and converts them to camelCase.

## Token scopes

`configure` validates the token with `GET /v1/session`, which requires read access to the `fundacao` family. A token without this scope receives a 403, and the CLI leaves the profile unsaved. `current-user me` and `auth describe` require the same access.

## E1 services

- `w.currentUser.me()` returns the current user.
- `w.catalogs` and `w.schemas` support list, get, create, and update. Schema names use `catalog.schema`.
- `w.tables` supports list, get, delete, update, updateColumn, listDropped, undrop, and sample. Table names use `catalog.schema.table`.
- `w.volumes` supports list, create, read, and delete.
- `w.apiClient.do(method, path, { body })` calls any route.

## E2 services

- `w.jobs` supports list, get, create, delete, reset, pause, resume, listRuns, getRun, cancelRun, and `getRunOutput`. A partial `update` reads the current job, merges `new_settings` at the top level on the client, and writes it with If-Match. `runNow(id)` returns a waiter. Use `await (await w.jobs.runNow(id)).wait({ timeoutMs })` to wait for completion.
- `w.runs` supports list, get, cancel, getAttempt, and `waiterFor(run)`.
- `w.sql.execute({ statement | queryId, datasets, inputs, ... })` saves a query with `POST /v1/queries:save` (requires write access) and runs it with `POST /v1/queries`. It returns a `SqlExecution` with `wait()` and `result()` (`GET /v1/results/{run}`). Every saved query must reference at least one dataset, so the server rejects a standalone `select 1`. There is no per-query pool selection.
- `w.queries` supports list, get, create, update (creates a new version), and setTags. For tag updates, use the list's `tagsRevision` as the If-Match value. The query version is separate.
- `w.queryHistory.list` returns query history. `w.warehouses` supports list, get, create, edit, delete, start, and stop through `/v1/compute-pools`. `w.alerts` supports list, get, create, history, pause, and resume.

## Generated types

`scripts/generate.mjs` reads `contracts/v1/openapi.json` and `contracts/v1/datacube.schema.json` and writes request and response types and the operations table to `src/generated/`. Commit generated files to Git.

```sh
npm run generate   # Regenerate src/generated
npm run check      # Fail on stale generated files, then run tsc --noEmit
npm run build      # Compile to dist/ with tsc
npm test           # Run unit tests with node --test and a mock HTTP server
```

For local development without installing packages, link `typescript` 5.9.3 and `@types/node` 24.10.0 into `node_modules` using directory junctions. Both versions are pinned without `^`.

## E3 services

- `w.workspace` supports list, getStatus, mkdirs, delete, export, and importNotebook. The client resolves paths by walking the folder hierarchy. `w.trash` supports list, restore, delete, and empty.
- `w.files` operates on `dc:/Volumes/<catalog>/<schema>/<volume>/...` and exposes `ls`, `download`, `mkdir`, `rm`, and `upload`. Uploads use chunks of up to 1 MiB with a 16 MiB file limit and an If-Match value at each step.
- Other services include `w.pipelines` (including `startUpdate` with a waiter), `w.dashboards` (alias `w.lakeview`), `w.apps`, `w.permissions`, `w.tokens` (create and delete surface the server rejection), `w.servicePrincipals`, `w.notificationDestinations`, `w.connections`, and `w.tessAgents`.
- `w.warehouses.waiterFor(pool, 'ready' | 'stopped')` waits for start and stop operations.

## E4 services

`test/coverage.test.ts` calls every method against a mock server that records requests. Each request must match an OpenAPI route and include If-Match when required. The test fails if coverage falls below 403 of the 436 routes available to tokens. Coverage was 32% before E4. Run `DATACUBE_COVERAGE_MISSING=1 npm test` to list uncovered routes.

- **Ontology** includes `w.objectTypes`, `w.objectTypeGroups`, `w.objects` (queries, aggregation, graphs, paths, and geospatial operations), `w.analyses`, `w.ontologyFunctions`, `w.runtimes`, `w.actionDefinitions`, `w.actionProposals`, `w.approvals`, and `w.actionInvocations`. The server rejects token-based proposal approvals and action execution with 403.
- **Collaboration** includes `w.comments` (threads on queries and notebooks, including resolve and reopen) and `w.presence`.
- **Governance** includes `w.dataQuality`, `w.qualityMonitors`, `w.dataClassification`, `w.dataClassifiers`, `w.policies`, `w.governedTags`, `w.functions`, `w.sqlCommands`, `w.groupNesting`, `w.tagAutomations`, `w.tags`, `w.certification`, `w.accessRequestDestinations`, `w.audit`, `w.preferences`, and `w.workspaceSettings`.
- **Assets and operations** include `w.assets`, `w.datasets`, `w.activity`, `w.feedback`, `w.workspaceFiles`, `w.search`, `w.principals`, `w.installation`, `w.backups`, `w.engines`, `w.notificationDeliveries`, `w.notebooks`, `w.workspaceItems`, and `w.orchestration`.
- **AI** includes `w.modelProviders`, `w.models`, `w.routingPolicies`, `w.memories`, `w.tess`, `w.conversations`, `w.tessAssistant`, `w.connectors`, and `w.ingestions`.
- Protected writes accept `{ etag, idempotencyKey }`. Without `etag`, the SDK reads the current revision before writing, using the ETag header or the `etag` or `revision` field in the response body.
