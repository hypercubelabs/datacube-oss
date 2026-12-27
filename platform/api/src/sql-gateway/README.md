# HiveServer2 adapter

The gateway uses TBinaryProtocol over HTTP and protocol V6 (columnar results) with the [Apache Hive 4.0.1 IDL](https://github.com/apache/hive/blob/rel/release-4.0.1/service-rpc/if/TCLIService.thrift).

The IDL has SHA-256 digest `0146013b0bf6f9d794364dac40d1537662708aa62c548548191eb5cd821c391b`.
Apache Thrift compiler 0.12.0 (image `thrift:0.12.0`) generated `generated/` using `thrift --gen js:node -out generated TCLIService.thrift`. Its `package.json` selects CommonJS. The lockfile pins the Node runtime to `thrift@0.22.0`. The distribution includes the official LICENSE and NOTICE.

The adapter keeps temporary handles. Restarting the API invalidates sessions. Every RPC rechecks credentials, scope, membership and CAN USE. Results pass through the catalog's authorized reader. Only SELECT/WITH statements over registered tables are allowed. The gateway provides no alternate executor or physical access path. Sessions reject user proxying and arbitrary settings. Metadata is revalidated, LIKE filters have bounded cost and the gateway does not cache rows.

Global limits are 4,096 operations and 1,000 sessions. Each credential permits 64 sessions, each with up to 128 operations. Idle sessions expire after 15 minutes. Execution honors the pool timeout up to one hour.

Timestamps convert to UTC without a time zone (Hive TIMESTAMP) and retain up to nine fractional digits. Clients must interpret them as UTC. Integers are exact 64-bit BIGINT values. Decimals remain text with precision and scale, and binary values remain bytes. Pages contain up to 100 rows. Responses have a 1 MiB limit. Rejecting an oversized page preserves its cursor.

## Verified clients

All verified clients use HTTP transport with Basic authentication (`token` as username, PAT as password).

- Apache Hive JDBC 4.0.1 (Java and Tableau's `.tds` URL)
- impyla 0.24.0 (Python)
- gohive v1.8.1 (Go)
- dbt-hive 1.11.2 (dbt with impyla 0.22.0)

The UI's connection snippets and files come from `frontend/src/services/compute-connect-code.js`. `test/pg/sql-gateway-clients.test.ts` runs the same text with each real client inside a network-isolated container (`--network none`). OAuth and ODBC require separate verification before claiming support. The Power BI `.pbids` file points to a separately installed HiveServer2 ODBC driver. Testing that connection requires both Power BI and the driver.

## Additional client requirements (DAT-279)

- `GetTypeInfo` returns the 18 columns from JDBC `DatabaseMetaData.getTypeInfo` and ODBC `SQLGetTypeInfo`, with names and codes matching `GetColumns`. Tableau reads this list on connection.
- For operation logs, `FetchResults` with `fetchType` 1 returns a single run status line (`Run <id>: <state>`) only when the state changes. `FETCH_FIRST` repeats the last line. Operations without runs (USE and metadata) have empty logs. Scope matches `GetOperationStatus`.
- Unsupported methods follow HiveServer2 behavior after the same CAN USE check. IDL methods return their own response with an error TStatus (`HYC00`). Methods outside the IDL, such as `GetLog` from impyla and PyHive, return the Thrift `UNKNOWN_METHOD` exception. The client falls back to `FetchResults` for logs. Names outside the Thrift method format are rejected.
- HiveQL backtick-quoted identifiers (`` `schema`.`table` ``) convert to double-quoted identifiers before validation. Hive JDBC reports the backtick through `getIdentifierQuoteString`, and dbt-hive and PyHive quote names this way. The gateway preserves quoted strings and comments.
- Leading SQL comments, such as dbt's `/* {"app": "dbt", ...} */` prefix, allow SELECT/WITH recognition and remain in the executed SQL.

## Running client tests

Run `node test/hs2-clients/prepare.mjs <directory>` once to download the pinned clients (pip, Go modules and the Hive JDBC JAR with SHA-256 verification). Then run `DATACUBE_TEST_HS2_CLIENTS=<directory> node --test test/pg/sql-gateway-clients.test.ts` with test PostgreSQL, Docker and the DuckDB worker. Without the variable, the test is skipped.

GetOperationStatus waits one second outside the transaction before revalidation. This spaces out sequential JDBC polls. Concurrent connections still share the PAT quota of 120 requests per minute. CancelOperation has no such delay.
