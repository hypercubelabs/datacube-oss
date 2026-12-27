# Query history (DAT-63)

`GET /v1/query-history?status=&user=me|all&from=&to=&limit=&cursor=` returns `{items, nextCursor}`. The additive contract lives in `contracts/src/queryhistory.mjs`. Foundation owns the `query-history` concept.

The module combines two public in-process APIs within the authenticated identity's transaction.

- `RunsService.listQueryRuns` reads `fundacao.runs`, `fundacao.run_attempts` and Foundation artifact metadata. It enforces tenant and workspace scope and the same authorization as the run itself (ownership or a read policy). It omits the spec, parameters, artifact contents and worker credentials.
- `QueriesService.get` revalidates read access to the executed version. An inaccessible, missing or internal query produces no item or SQL text. Run ownership alone never grants SQL access. `user=all` preserves both checks.

Each item includes `run`, `query`, `sql`, `subjectId`, `status`, `createdAt`, `startedAt`, `finishedAt`, `durationMs`, `rowCount` and `error` (the run's Problem or null). Saving a newer version leaves the executed version intact. Start time is the recorded start of the first attempt assigned to a worker. Duration includes all attempts through the recorded end of the run. Missing start or end time yields null duration. **The current Runs API does not record row counts. `rowCount` is null. Clients must never infer zero.**

Existing runs record the definition digest without a reference to the requested query. The reader associates a run only if exactly one `query` artifact has that digest in the workspace. Missing or ambiguous matches, including two queries with identical executable bodies, omit the run. Selecting the first match could attribute execution to the wrong resource. Recovering those bindings requires changes by the Runs registry owner. This projection leaves existing runs untouched.

Results sort by `createdAt DESC, run.id DESC`. Defaults are `user=me` and `limit=50`, with limits from 1 to 200. Inclusive `from` and exclusive `to` filter `createdAt` using ISO 8601 UTC timestamps with `Z`. Reversed intervals, impossible dates and invalid status, user, limit or cursor values return 400. Extra fields cannot select tenant, workspace or subject. Missing authentication returns 401 before filtering. Missing security or catalog dependencies return 503.

The cursor uses AES-256-GCM with a key derived from the installation key. It binds tenant, workspace, subject, delegate, filters and limit without revealing positions of hidden items. Every page rechecks policy. Revocation after cursor issuance prevents the next read. A bounded scan can produce an empty page with `nextCursor`. Continue until the cursor is null. Responses include `Cache-Control: no-store`.

This projection adds no table, view, migration or storage. The only possible writes during a read are decision audits through the owning services. It never calls run or query write methods.

## Focused verification

Use **disposable** PostgreSQL capped at 256 MiB and remove it when finished.

```powershell
$env:NODE_OPTIONS='--max-old-space-size=384'
node platform/node_modules/typescript/bin/tsc -p platform/queryhistory/tsconfig.json
node platform/node_modules/typescript/bin/tsc -p platform/api/tsconfig.json
# Point DATACUBE_TEST_PG_ADMIN_URL exclusively to the disposable database.
node --test --test-concurrency=1 platform/queryhistory/test/pg/history.test.ts
```

The test uses Fastify, in-process OIDC/JWKS, real identity, policy, Runs and Queries services, and PostgreSQL with the application role and RLS. Fixtures are test-specific. Coverage includes historical versions, durations, errors and nulls, filtering, pagination, denial even for run owners, `all` without expanded privileges, tenant and workspace isolation, cursor integrity and binding, revocation between pages, persistent audits and no writes to the source domains.

## Frontend integration

This module supplies the API. The separate browser walkthrough requires frontend integration. Open SQL > Query History, execute a readable query through the normal workflow and verify status, subject, SQL and timestamps. Filter by user, status and period. Paginate, then revoke read access before the next page. Check the network, console and database while preserving IDs, data and configuration. The API tests do not certify this walkthrough.
