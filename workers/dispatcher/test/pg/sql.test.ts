// The end-to-end SQL query in PC (DAT-39, SEC-02): the production code (reader per page with policy, catalog, execution service, result publisher,
// dispatcher) against S3 and Polaris FALSOS in process and a lie DuckDB. The same scenarios run with DuckDB and Polaris for real in
// test/integration/sql.test.ts (job armazenamento.yml).
import { fakeBackend } from '../support/fake-backend.ts';
import { defineSqlScenarios } from '../support/sql.ts';

defineSqlScenarios({ mode: 'fake', build: fakeBackend });
