# SQL alerts — DAT-64

`contracts/src/alerts.mjs` adds a specialized projection of `Automation` with kind `alert` in the Actions group. Definitions use `acoes.automations`, the storage already designated in the registry. `acoes.alert_history` records each evaluation and its in-product notification. The generic `Automation` contract remains available.

## HTTP and access

`POST /v1/alerts` requires `Idempotency-Key`. GET requests on the collection and `/history` return `{items,nextCursor}`. Pausing and resuming require an empty object `{}` as the body, `Idempotency-Key`, and `If-Match`. The response is 201 with the new revision's ETag. Reads revalidate the pinned query and every input through the Queries and Catalog APIs. Only the owner can pause or resume an alert. Request bodies cannot specify the acting identity.

## Scheduling and evaluation

Schedules use `intervalSeconds` (60 seconds to 365 days) and a UTC `startAt`. An overdue evaluation runs once. The next deadline stays on the original schedule without replaying every missed interval. Runs for a single alert never overlap. Pausing prevents new runs and lets an already accepted run finish.

The query must return exactly one row containing the selected column.

- `>` and `<` accept integer and decimal values with exact decimal comparison.
- `=` requires compatible types.
- `changed` requires `value=null` and compares typed values after normalizing equivalent integers and decimals. The first reading establishes the baseline and returns `ok`.

An empty, multirow, or partial result, or a missing column, returns `error`. Completed evaluations use `ok/triggered/error`. A `pending` evaluation has an active run.

## Execution and notifications

The evaluator calls the public `Queries.run`, `Runs.getRun`, and `Catalog.readResult` interfaces. It never reads their module tables directly. It reconstructs the owner's identity from current memberships before admission and before consuming the result. It stores no token, session, or raw result. Each triggered evaluation records a `channel=product` notification in its own history without external delivery.

This work explicitly excludes the UI. The frontend owner will validate the installation on port 8470 visually and enable the menu during integration.
