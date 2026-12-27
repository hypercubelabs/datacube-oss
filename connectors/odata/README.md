# OData v4 (DAT-286 / CON-14)

The OData v4 reader runs in the `database-python` worker and uses the same authorized Unix socket as database connectors. The API stores passwords in the vault, discovers tables asynchronously and publishes Parquet through the existing Catalog and snapshot receipt workflow. The ingestion wizard covers Service URL, connection, source, destination, schedule and monitoring. This reader enables only OData and preserves the existing cards.

## Configuration and contract

Set `DATACUBE_DATABASE_CONNECTORS=on`. Administrators must approve the host, port, IP addresses and TLS settings in `DATACUBE_DATABASE_DESTINATIONS` consistently across the API, dispatcher and gate. The URL entered in the interface must match this approval. Plain HTTP works only for an explicitly approved private test destination. Implementation left existing installations unchanged.

| Endpoint | Operations |
|---|---|
| `/v1/odata-connections` | POST to create, GET to list, GET `/{id}` for details and PUT `/{id}/password` to rotate credentials. |
| POST `/{id}/test` | Discovers CSDL XML. GET `/{id}/schemas` and `/tables?schema=...` read only confirmed discovery results from the current revision. |
| POST `/{id}/ingestions` | Admits full or incremental ingestion. GET `/v1/odata-ingestions/{id}` tracks the run and confirmed snapshot. |
| `/v1/odata-schedules` | POST, GET, details and POST `/{id}/pause` or `/resume` with revision and idempotency checks. |

The connection body is `{name, host, port, path, tls, username, password}`. Supply `password` as text only during creation or rotation, or use an existing vault reference. Responses contain only `SecretRef`. This release supports HTTP Basic authentication. Anonymous access, OAuth and external provider flows are unsupported.

Migration `dados/0058_odata_connections.sql` creates connection, operation and schedule tables with FORCE RLS. `contracts/concepts.yaml` records ownership. The capability pilot explicitly excludes these 14 operations, leaving six eligible operations and a denominator of six. Generated contracts, SDK, platform, capability definitions and frontend artifacts reflect the changes.

## Reads and integrity

`$metadata` supplies namespaces, EntitySets and primitive columns. The reader supports integers, declared decimals up to 18 digits, booleans, dates, DateTimeOffset up to six fractional digits, strings, Guid and binary. Complex types, inheritance, decimals without precision, floats and excess precision fail discovery without silent partial results. XML DTDs and entities are forbidden.

Full ingestion replaces the snapshot. Incremental ingestion requires a monotonic, non-null integer, decimal or timestamp column. It uses `$filter` and `$orderby`. JSON preserves exact integers and decimals. The reader converts timestamps to UTC. Updates, deletes, late events with a watermark at or below the current value and delta links go undetected. The same stream, destination, snapshot and watermark binding rules as database connectors prevent resuming over an externally changed base.

Every `@odata.nextLink` must stay within the approved origin and root. Relative paths resolve against the current page. Equivalent repeated URLs cause failure without partial publication. The reader rejects redirects, embedded credentials, fragments, excess pages, bytes or rows, and schema drift. Limits are 256 pages, 16 MiB of response data, 100,000 rows, the run output budget and 60 seconds. Up to 258 single-use capabilities with unique nonces allow the server to close connections between requests. Each connection receives live authorization checks, including after DNS resolution and throughout the attempt.

Jobs & Pipelines consumes `/v1/connectors`, where SQL and OData appear as projections of persisted streams. Each projection applies the connection and destination ACLs, shared pagination, cursor access only with unrestricted data access, and confirmation of the same snapshot and attempt. Archiving is unavailable (`canArchive:false`). The Jobs & Pipelines page remains unchanged.

## Validation

`platform/ingestion/test/pg/odata-local.test.ts` uses disposable PostgreSQL, the HTTP API, vault, dispatcher, a gate with live policy and database checks, and a network-isolated Docker worker. JayStack OData v4 0.2.13 (MIT) runs in a separate container and stores synthetic records only at the source. It closes every connection and paginates in pairs to exercise distinct capabilities.

The test passed **1/1** with no skips in 21.2 seconds. It covered discovery, full ingestion, new incremental rows and ties, empty resumption, scheduling and scanning, lineage, idempotency, CAS, invalid credentials, user and tenant boundaries, omission of secrets from responses and audits, five consecutive failures and revocation. Cyclic and off-origin pagination links were rejected before a new connection, preserving the previous snapshot and cursor.

The same test covered `/v1/connectors` list and detail views, pagination across two pipelines and 1,001 operations seeded directly into a database fixture. That history checked the projection query. It represents **no physical execution of those 1,001 operations**.

| Additional checks | Passed |
|---|---:|
| PostgreSQL SQL and archive regressions with declared sandbox and publisher doubles | 7/7 |
| Pure OData type tests | 2/2 |
| Egress and watermark | 5/5 |
| Focused frontend checks | 16/16 |
| Capabilities | 12/12 |

No tests in these groups were skipped. The publication check used in-process staging and Polaris doubles and produced and decoded actual Parquet data. It excluded a full Iceberg installation and authenticated browsing of the reference system. Cleanup removed the test services, gate volumes and `dat286-*` tags while preserving existing images and the installations on ports 8470 and 8480.

To repeat the check, build `tests/source/Dockerfile` with a dedicated tag, prepare `/proof/source.json` with a random credential and use a disposable `/data` directory. Set `DATACUBE_TEST_PG_ADMIN_URL`, `DATACUBE_TEST_ODATA_CONTAINER=dat286-odata-source`, `DATACUBE_TEST_ODATA_USER/PASSWORD` and `DATACUBE_TEST_GATE_IMAGE`. Never print the credential file. The helper creates and removes only `dat286-odata-gate` and `dat286-odata-socket`.

## References

[OData v4](https://www.odata.org/documentation/) · [JayStack OData v4](https://github.com/jaystack/odata-v4-server) · [Data Flows Custom Connector](https://docs.databricks.com/aws/en/ingestion/custom-connectors)

Custom Connector remains pending. Its documented interface requires Python `LakeflowConnect` code, a `StructType` schema, ingestion metadata, offsets, dependencies and a connection specification. An arbitrary REST endpoint alone is insufficient.
