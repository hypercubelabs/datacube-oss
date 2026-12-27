# Ontology Functions (DAT-120)

Apps and agents can reuse server-side logic through concepts named after Palantir Foundry. These include a **Function**, a published version, **Live Preview** (`test` execution) and **Ontology edits** as output. A Function is a `function/ofn-<apiName>` policy resource. Creators receive `read`, `write`, `execute` and `publish`.

| Route | Behavior |
|---|---|
| `POST /v1/ontology-functions` (Idempotency-Key) | Creates a TypeScript or Python Function without a version. |
| `GET /v1/ontology-functions[/{id}]` | Lists Functions the caller can read. ETag equals the revision. |
| `POST /v1/ontology-functions/{id}/versions` (Idempotency-Key, If-Match) | Publishes an immutable version with a higher semantic version than the last and a catalog runtime (`node-22@1` or `python-3.12-data@1`). |
| `GET /v1/ontology-functions/{id}/versions[/{version}]` | Returns published versions. |
| `POST /v1/ontology-functions/{id}/executions` (Idempotency-Key, If-Match), 202 | `test` runs a draft and requires `write`. `call` runs a published version and requires `execute`. |
| `GET /v1/ontology-function-executions/{id}` | Only the requester can view the receipt containing typed result, bounded logs and usage. |
| `GET/PUT /v1/ontology-functions/{id}/draft` | Persistent draft requiring write access. PUT requires Idempotency-Key and If-Match. |
| `GET /v1/ontology-functions/{id}/insights` | Daily metrics and totals for 30 days, P95 and authorized consumers. |
| `PATCH /v1/ontology-functions/{id}` | Deprecate or delete without consumers. Requires Idempotency-Key and If-Match. |

## Execution

1. **Publish.** The service strips TypeScript types using Node before sandbox execution. A module wrapper passes arguments in declaration order and captures `console`. The Python wrapper receives keyword arguments and captures `print`. The body becomes a `function` artifact in the Runs registry. `fundacao.runtime_bindings` pins the runtime, preventing removal while in use. Test versions use `test-<digest>` and stay outside the published list.
2. **Call.** Ontology's `readObjectForFunction` authorizes `object` and `objectList` parameters at admission. It omits inaccessible properties, returns 404 for objects outside the row filter and exposes only declared links with visible endpoints. The spec retains only original arguments containing IDs. Immediately before sandbox execution, `createFunctionParameters` rereads objects and links as the current Principal and records a digest per attempt. The sandbox receives only this current JSON as `__datacube_args`. Code has no credential, database or network access. Runs rejects direct submissions of `ofn-*` artifacts, including previews.
3. **Result.** The worker returns a `datacube.function.v1` envelope with value or error, bounded logs and usage. The sink verifies identity, spec, active run and attempt. The publisher checks policy and compares the current read with the worker's input. Receipt reads repeat the comparison. Tess uses intersected permissions and the receipt stays bound to the same subject and delegate. Success requires a receipt. `usage` records observed CPU and peak per-process RSS. For Node these are supervisor observations from `/proc`, independent of the aggregate cgroup peak. A requested budget can only lower the Function's limits.

Failure codes include `function_error` (exception message in the final log entry), `invalid_output` (declared output mismatch), `quota_exceeded` (memory or CPU) and `lease_expired` (timeout). Defaults are 10 CPU seconds, 256 MiB, a 30-second timeout and 256 KiB each for input and output.

DAT-125 added drafts, version-specific configuration, lifecycle management and metrics. Published configuration is immutable (1–30 seconds, 128–256 MiB). Older versions without configuration retain the defaults. Preview leaves the ontology unchanged and retains its execution artifact and receipt.

The internal `function_consumers` registry tracks pinned versions and publication or deprecation notices. Consumer owners use `bindFunctionConsumer`, `unbindFunctionConsumer` and `functionConsumerNotices` without a creation route. Even bindings with names hidden from the caller block deletion. Consumer UI integration is reserved for DAT-126/128/133/134.

DAT-126 adds Functions inside Actions through a pinned `function` rule with the Actions owner registering the consumer. Egress, GPU access and library installation are out of scope. This module sends no external notifications.

## Tests

```
npm run test:unit                                   # Compilation, envelope and typed result
npm run test:db                                     # API and real PostgreSQL. Skips the Docker test.
DATACUBE_DOCKER_TESTS=functions DATACUBE_PYTHON_DATA_LIBS=<directory> npm run test:db   # Also exercises the real dispatcher and Docker
```

Migration `0010` retains its original checksum. Migration `0011` adds IDs, signatures and preparation records. History entries without verifiable IDs return 404 and remain stored. `test/pg/main-upgrade.test.ts` builds and runs a baseline using sources from the trusted revision in `DATACUBE_UPGRADE_BASE` (full SHA preceding the tested migrations), applies the integration and executes the same published versions on the same runtimes. The [full procedure](../../workers/README.md) also tests UDFs with physical storage.
