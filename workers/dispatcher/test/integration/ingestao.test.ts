// The end-to-end intake with Polaris and SeaweedFS of VERDADE (Job armazenamento.yml in a container on the internal Compose network, in series): the Python adapter with
// PyIceberg and PyArrow (including `rows` of the Parquet sent), the worker.py of truth as subprocess and the disposable PostgreSQL of proof. The scenarios are the ones of
// test/support/cenarios-ingestao.ts (the same ones that run with the fake ones in PC). Without DATACUBE_POLARIS_ENDPOINT (outside the job) the tests are skipped.
import { pythonParquetRows } from '../../src/python-adapter.ts';
import { defineIngestionScenarios } from '../support/cenarios-ingestao.ts';
import { realBackend } from '../support/real-backend.ts';

// The test image has Python in PATH; worker.py runs as a subprocess (the container isolation is proven in test/docker).
process.env.DATACUBE_PYTHON ??= 'python';

defineIngestionScenarios({
  mode: 'real',
  build: realBackend,
  parquetRows: pythonParquetRows({ env: { ...process.env, DATACUBE_POLARIS_CATALOG: 'datacube' } }),
  skip: !process.env.DATACUBE_POLARIS_ENDPOINT && 'sem Polaris e SeaweedFS (rode pelo job armazenamento.yml)',
  timeout: 300_000,
});
