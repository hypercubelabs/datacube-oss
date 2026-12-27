# Jobs and scheduling (DAT-62)

A Job is an immutable sequence of up to 50 tasks private to the owner. Each task references a published saved query (`query` with a numeric version) or published pipeline (`pipeline` with a `vN` version), with its own parameters and budget. The `visual_preparation` task (DAT-281) runs Run all against the latest saved version of a Visual data prep document. The UI's Schedule action creates this task.

Each task waits for confirmed success of its predecessor. Failure ends the occurrence. Another manual trigger needs a new key. Multiple occurrences of a job can run concurrently within execution service limits.

The module calls only the public interfaces `queries.run` → `runs.submit/getRun` and `pipelines.getVersion/start/getExecution/advance`. It never writes query, pipeline or run tables or changes the dispatcher. Queries use the current snapshots of declared datasets authorized by the Queries service, with a fixed query code version. Pipelines retain the inputs and versions from publication.

## HTTP

All routes use authenticated identity and server-resolved tenant and workspace. Only owners can read, trigger, pause or resume their jobs. Trigger commands never accept identity, groups, tasks or execution state.

| Method and route | Result |
|---|---|
| `GET /v1/jobs` | `{items, nextCursor}` with `limit` 1–100 (default 20) and a signed `cursor` |
| `POST /v1/jobs` | 201 `Job` with `Location` and `ETag`. Request body is `JobCreateRequest`. |
| `GET /v1/jobs/{id}` | `Job` and `ETag` |
| `POST /v1/jobs/{id}/runs` | 202 `JobRun` with monitor `Location`. Send an empty body or `{}`. |
| `GET /v1/jobs/{id}/runs` | `{items, nextCursor}` |
| `GET /v1/jobs/{id}/runs/{runId}` | Updated `JobRun` monitor |
| `POST /v1/jobs/{id}/pause` | 200 `Job`. Send an empty body or `{}`. |
| `POST /v1/jobs/{id}/resume` | 200 `Job`. Send an empty body or `{}`. |
| `PUT /v1/jobs/{id}` | 200 with a new `Job` revision. Request body is `JobCreateRequest`. |
| `DELETE /v1/jobs/{id}` | 200 tombstoned `Job` |
| `POST /v1/jobs/{id}/runs/{runId}/cancel` | 200 `JobRun` (`cancel_requested` until children finish) |

Writes require `Idempotency-Key`. Routes with `{id}` also require the Job's `If-Match: "<revision>"`. Manual triggers remain available while paused. Manual replay outlives the general idempotency window. The same key per tenant, owner and operation returns the existing occurrence. Reusing a key with another job or revision returns 409. Reading lists or monitors never advances execution. Cursors expire after ten minutes and bind route or job, tenant, workspace, owner, groups, purpose, limit and policy version.

Editing replaces the definition and increments the revision. Each `JobRun` stores its accepted definition, so active occurrences finish the pinned revision. Deleting a job creates a tombstone, pauses scheduling and blocks reads, lists and new triggers. Existing occurrences finish against their pinned definitions.

Cancellation uses the **Job** ETag and requests cancellation of actual query runs and pipeline child runs already created. While the executor confirms, the monitor shows `cancel_requested`, the scheduler starts no further tasks and the database keeps the JobRun `running` so the scanner can find it again.

### Create a job

Replace the example references with existing workspace resources.

```json
{
  "name": "Refresh sales",
  "schedule": { "cron": "*/5 * * * *", "timezone": "UTC" },
  "tasks": [{
    "id": "vendas", "kind": "query",
    "query": { "tenantId": "tenant", "workspaceId": "workspace", "kind": "query", "id": "consulta", "version": "1" },
    "parameters": {},
    "budget": { "cpuMillis": 2000, "memoryBytes": 268435456, "timeoutSeconds": 30, "inputBytes": 16384, "outputBytes": 16384, "egressHosts": [], "maxCalls": 0 }
  }]
}
```

## Scheduling and recovery

- Cron uses five numeric fields in UTC, with Sunday as 0. It supports `*`, lists, ranges and steps. Seconds, names and macros are unsupported. If both day-of-month and day-of-week are restricted, either can match. Impossible expressions are rejected.
- PostgreSQL stores `next_run_at` and each `cron:<UTC timestamp>` occurrence. A tick admits only the most recent due occurrence and computes the next one from now, without creating a backlog. Already admitted occurrences remain recoverable. Explicit resume skips the paused period and computes the next future time.
- `FOR UPDATE SKIP LOCKED` on the job coordinates instances. Manual triggers, pause and resume lock the same row. Unique indexes protect cron occurrences and manual keys.
- Admission through public services, task binding, occurrence state and schedule advancement share a transaction. A crash before COMMIT rolls back everything. After COMMIT, the next process finds the persisted binding independently of other modules' idempotency receipt lifetimes.
- The owner comes from the job created by the session. The service stores no tokens. `executionIdentity(..., {refreshPrincipal:true})` rereads membership and groups before every advancement. Target APIs recheck current policy. Revocation prevents new tasks and records an explicit failure. Already admitted runs follow executor revocation guarantees. Jobs does not cancel them automatically.
- A transient dependency or quota failure rolls back only the affected job and delays retry by 30 seconds. The fifth consecutive failure pauses the job, increments its revision, removes the next trigger, sets `pause_reason=tick_failure_limit:<code>` and audits `job.pause.automatic`. The counter and reason persist. Success resets the count and explicit resume clears the failure. Automatic pause also suspends pending occurrences until resume, even on jobs without cron. Other jobs continue.
- A permanent refusal produces `JobRun.failed`. `failureCode` preserves the Problem from the query or the failed pipeline step's run.

## Configuration and integration

Migration `platform/db/migrations/jobs/0001_jobs.sql` creates `jobs.jobs` and `jobs.job_runs` with FORCE RLS, owner `jobs_owner` without LOGIN or BYPASSRLS and column-specific update privileges. The migration runner includes the `jobs` group after the existing groups. The application role never changes the definition, owner or occurrence bindings directly.

The API module manages scheduler startup and shutdown when supplied with `DATACUBE_JOBS_SYSTEM_DATABASE_URL` or `DATACUBE_JOBS_SYSTEM_DATABASE_URL_FILE`. Use separate **datacube_system** credentials. The scanner reads only tenant, schedule and state. Definitions, subjects, parameters and receipts stay hidden.

The shared registry accepts schedulable services shaped as `{ kind, tick(session, ctx) }`, including Jobs and Alerts. The scanner uses a UNION over due jobs and alerts and pending executions in `jobs.job_runs` and `acoes.alert_history` without a fixed tenant list. Migrations `alerts/0002_system_scan.sql` and `jobs/0002_tick_failures.sql` retain FORCE RLS and grant only scheduling and state columns to the scanner.

Work runs through `context.db` as `datacube_app` in one transaction per tenant and kind. Failure in one kind leaves others intact. The scheduler ticks every five seconds without overlapping ticks in one process. Each batch takes up to 20 jobs and 20 pending occurrences per job. A closed restore gate blocks scheduling.

Without a configured scanner, the API supports managing manual jobs but returns 503 on triggering, creating cron schedules or resuming a schedule. A composition injecting `context.jobs` without a scanner credential also takes responsibility for the cycle through `createJobScanner` and `createJobsScheduler({ schedulables: [...] })`. Installation integration must configure the credential. The module leaves `distribution` and the frontend unchanged. Alerts registers `AlertsService.tick` in the same cycle and has no separate timer.

Source contracts live in `contracts/src/jobs.mjs` with dedicated fixtures. Routes are in the Transformation section of `contracts/src/openapi.mjs`. Regenerate derived artifacts during integration.

## Verification and integration walkthrough

Run `node --test platform/jobs/test/unit/cron.test.ts` and, with `DATACUBE_TEST_PG_ADMIN_URL` pointing to disposable PostgreSQL, `node --test --test-concurrency=1 platform/jobs/test/pg/jobs.test.ts`. The tests use a real database and service interfaces, with explicit doubles only for engine results and physical publication.

Coverage includes the most recent occurrence after 30 days of delay, pause on the fifth failure across instances, specific query and pipeline failure causes, replay with an unavailable target, query → pipeline ordering, fixed versions, pre-COMMIT rollback, lost responses and replay, restart, concurrency, cron, pause and resume, isolated failures, revocation, scope, FORCE RLS, the restricted scanner, cursors and authenticated HTTP.

The concept guard in `frontend/scripts/check-concepts.mjs` must map the `jobs` subgroup to `transformacao` for `jobs/`, `jobs.jobs` and `jobs.job_runs`. The original check covered eight groups and only the `aplicacoes_dashboards` subgroup. Its syntax check passed for 383 modules while these three ownership checks failed. Both new concepts already declare storage and Transformation ownership. The PostgreSQL test applies the migration and checks FORCE RLS and grants independently.

### Browser walkthrough

This walkthrough belongs to Jobs UI integration and is separate from the backend tests above.

1. Apply the migration and configure the scanner during an upgrade that preserves data, IDs and configuration.
2. Publish an actual query and pipeline. Create a job with their exact versions and a UTC cron schedule. Check the list, details and empty initial history.
3. Trigger it manually. Monitor the actual runs and verify that the second task waits for the first to succeed. Resend the request with the same key and confirm the same ID.
4. Wait for a scheduled occurrence. Restart only the API during execution and check for duplicates in history and the database. Verify the owner's identity in the spec and audit trail.
5. Pause the job, verify that automatic triggers stop and trigger it manually. Resume and check the next future time.
6. Revoke execution access or the owner's membership. Wait for the occurrence and verify an explicit failure without a new task. Another owner, workspace or tenant receives 404.
7. Check the console, network, persistence and preceding items. Leave the updated installation running. The backend work did not run this walkthrough or alter the active installation.
