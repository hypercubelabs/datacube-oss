// The end-to-end SQL query with Polaris and SeaweedFS of VERDADE and the actual DuckDB (Job armazenamento.yml): duckdb_worker.py as a subprocess, with the lock wheel
// in /opt/datacube-libs of the test image. The scenarios are test/support/sql.ts (the same ones that run with the fake ones in PC, in test/pg/sql.test.ts).
// Without DATACUBE_POLARIS_ENDPOINT (outside the job) the tests are skipped.
import { realBackend } from '../support/real-backend.ts';
import { defineSqlScenarios } from '../support/sql.ts';

defineSqlScenarios({
  mode: 'real',
  build: realBackend,
  skip: !process.env.DATACUBE_POLARIS_ENDPOINT && 'sem Polaris e SeaweedFS (rode pelo job armazenamento.yml)',
  timeout: 300_000,
});
