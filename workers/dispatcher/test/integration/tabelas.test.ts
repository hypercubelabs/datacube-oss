// The end-to-end tables with Polaris and SeaweedFS of VERDADE (Job armazenamento.yml, in a container on the internal Compose network, in series): the Python
// adapter with PyIceberg and PyArrow, the worker.py of truth as subprocess and the disposable PostgreSQL of proof. The scenarios are the ones of
// test/support/cenarios.ts (the same ones that run with the fake ones in PC). Without DATACUBE_POLARIS_ENDPOINT (outside the job) the tests are skipped.
import { defineScenarios } from '../support/cenarios.ts';
import { realBackend } from '../support/real-backend.ts';

defineScenarios({
  mode: 'real',
  build: realBackend,
  skip: !process.env.DATACUBE_POLARIS_ENDPOINT && 'sem Polaris e SeaweedFS (rode pelo job armazenamento.yml)',
  timeout: 300_000,
});
