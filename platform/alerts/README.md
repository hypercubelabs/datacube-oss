# SQL alerts (DAT-64)

An alert is an Automation of kind `alert` in the Actions group. `acoes.automations` stores the immutable definition (a query pinned to a numeric version, condition, parameters, budget, schedule and owner) and its state. `acoes.alert_history` stores evaluations and local notifications. Migration `db/migrations/alerts/0001_alerts.sql` enables FORCE RLS on both tables. There are no database-level links to other modules' tables.

Routes include `GET/POST /v1/alerts`, `GET /v1/alerts/{id}`, `GET /v1/alerts/{id}/history`, `POST /v1/alerts/{id}/pause` and `/resume`. Lists return `{items,nextCursor}`. Creation requires `Idempotency-Key`. Pause and resume also require the definition's `If-Match` and a `{}` body. Only owners can change state. Reading the definition or history requires current read access to the query version and every input. Denied and missing IDs both return 404.

### Original creation request

The tenant and workspace in references must match the session. References cannot select the caller's identity. The following example illustrates the original pinned-query format, now retired for creation.

```json
{
  "name": "Orders above the threshold",
  "query": {"tenantId":"tenant","workspaceId":"workspace","kind":"query","id":"pedidos","version":"1"},
  "condition": {"column":"total","operator":">","value":{"type":"integer","value":"100"}},
  "schedule": {"intervalSeconds":300,"startAt":"2026-10-23T15:00:00Z"},
  "parameters": {},
  "budget": {"cpuMillis":2000,"memoryBytes":268435456,"timeoutSeconds":30,"inputBytes":16384,"outputBytes":16384,"egressHosts":[],"maxCalls":0}
}
```

“First value” reads the selected column in the first result row. An empty result or missing column produces an error. `>` and `<` compare integers and decimals without floating-point conversion. `=` accepts compatible types. `changed` uses `value:null`. The first evaluation establishes the baseline and subsequent evaluations compare digests without storing raw values. History shows `pending` during a run and `ok/triggered/error` after completion. Each triggered evaluation records `notification:{channel:"product",recordedAt:…}`. The original implementation sends nothing externally.

## Alert editor (DAT-277)

- **Editing and versions.** `PATCH /v1/alerts/{id}` with If-Match and Idempotency-Key updates only submitted fields. New SQL creates a new internal alert query (`sample-alert-<id>.<n>`), preserving the previous one for history. Every creation, edit and restore inserts a row in `acoes.alert_versions` (migration `alerts/0008_alerta_edicao_versoes.sql`, FORCE RLS). `GET /v1/alerts/{id}/versions` lists Version history. `POST /v1/alerts/{id}/versions/{n}/restore` copies a version into a new one. Use Workspace Rename to change the name.
- **Retired legacy alerts (DAT-248 E6-22).** The legacy creation route is gone. Installation bootstrap (`migrateLegacyAlerts`) converts each alert pinned to a saved query version into an alert with its own SQL. The pinned version becomes the internal query `sample-alert-<id>` with identical SQL, parameters, tables and artifact. The definition gets a new revision and version (`saved_by` = `system-installer`). Older versions point to internal copies and the audit trail records `alerts.migrated`. The saved query remains untouched. Missing pinned versions or artifacts prevent conversion. These alerts continue to work in legacy mode. `Alert.legacy` and the `type=legacy` list filter exist only for these cases.
- **Filtering.** Lists accept `owner=me`, `modifiedSince` (last edit, `updated_at`) and comma-separated `status` values (`not_run`, `unknown`, `ok`, `triggered`, `error`). History accepts `status`, `from` and `to`.
- **Conditions.** Operators include `> < = != >= <= is_null is_not_null changed`. Column aggregation supports First row, Sum, Count, Count distinct, Average, Median, Min, Max and sample Std dev. A threshold column with its own aggregation can replace a fixed threshold. Aggregations read up to 100 pages of 1,000 rows. `emptyResultState` determines the outcome for an empty result, defaulting to error. `POST /v1/alerts:test` (Test condition) uses the same evaluator on a readable Run all execution without persisting changes.
- **Schedule.** Choose an interval (`intervalSeconds` and `startAt`) or a Quartz calendar (`quartzCron` and IANA `timezone`, including Month and “Show cron syntax”). Quartz converts to the Jobs scheduler's five-field cron in the selected time zone.
- **Notifications.** Set `notification.frequency` to `once`, `always` or `at_most` with `retriggerSeconds`. `notifyOnOk` reports transitions from Triggered to OK. The subject and body in `template` support `{{ALERT_NAME}}`, `{{ALERT_STATUS}}`, `{{ALERT_URL}}`, `{{ALERT_CONDITION}}`, `{{ALERT_THRESHOLD}}` and `{{ALERT_COLUMN}}`. Workspace `destinations` use `/v1/notification-destinations` with secrets in the Datacube vault. Evaluation queues delivery as the alert owner through `platform/notifications`. History stores the event and each delivery ID. The notification worker sends through SMTP, Slack or webhook only with a configured destination and egress. Selecting a destination without an installed queue returns 503 with an explanation.
- **Run as and compute.** As in Jobs, `runAs` selects the current user, another person (workspace administrators only) or a service account with `use`. Evaluation runs as that identity. `warehouseId` (Connect) requires `execute` on the pool and follows Jobs behavior.
- **Comments.** `/v1/alerts/{id}/comment-threads` uses the shared comments service (`transformacao.comment_threads`, kind `alert`, migration `transformacao/0038_alert_comments.sql`). Any alert reader can comment.

## Scheduling and identity

The API registers `AlertsService.tick` with the shared `platform/jobs` scheduler every five seconds. Alerts has no separate timer or static tenant list. Discovery uses the restricted `DATACUBE_JOBS_SYSTEM_DATABASE_URL(_FILE)` credential (`datacube_system`) and a UNION of due schedules and pending runs across both modules. `alerts/0002_system_scan.sql` grants schema USAGE and SELECT only on `tenant_id/state/next_at` in automations and `tenant_id/status` in history using `system_scan` policies. Definitions, owners and results stay hidden. Execution uses `datacube_app` in the tenant transaction, honors restore and readiness gates and stops with Fastify.

Each pass processes up to ten definitions in the tenant transaction with `FOR UPDATE SKIP LOCKED`. Admission through public Queries, the run and history commit together. A new instance resumes stored pending runs. Pausing blocks new admissions while continuing to collect accepted runs. Owner memberships and groups are rechecked before admission and consumption. No session or token is stored. Queries use current snapshots of inputs declared by the pinned version. Errors never store free-form SQL or result messages.

`intervalSeconds` ranges from 60 seconds to 365 days. `startAt` is UTC and can be up to one year ahead. A delayed schedule runs once and advances to the next slot without a burst of catch-up runs. The local budget caps execution at 600 seconds and permits no external network access. Admission also applies engine and pool limits. Queued runs exceeding their deadline by 120 seconds receive a cancellation request through the Runs API and remain monitored until completion. Revocation ends evaluation with `access_denied` without consuming the result.

## Verification and integration

Run one command at a time from `platform` with `NODE_OPTIONS=--max-old-space-size=384`.

```text
node --test alerts/test/unit/condition.test.ts alerts/test/unit/schedule.test.ts
node --test --test-concurrency=1 alerts/test/pg/alerts.test.ts alerts/test/pg/editor.test.ts
node --test db/test/unit/migrate.test.ts
node node_modules/typescript/bin/tsc -p alerts/tsconfig.json
node node_modules/typescript/bin/tsc -p api/tsconfig.json
```

The PostgreSQL test requires `DATACUBE_TEST_PG_ADMIN_URL` for an exclusive disposable PostgreSQL instance capped at 256 MiB. It uses synthetic data, real IdP and domain APIs, a simulated physical publisher and a controlled result attachment. It omits DuckDB and the dispatcher. The installation's visual walkthrough remains a separate check.

The `frontend/scripts/check-concepts.mjs` guard recognizes `alerts` as a subgroup of `acoes` and `jobs` as a subgroup of `transformacao`. The PostgreSQL test uses registered API scheduler services and the shared scanner to evaluate alerts, including pending results, while retaining the first result row. UI enablement and real browser testing belong to frontend integration. The tests leave existing installations unchanged.

See the normative contract in [ADITIVO-DAT-64-alertas.md](../../docs/contratos/ADITIVO-DAT-64-alertas.md).
