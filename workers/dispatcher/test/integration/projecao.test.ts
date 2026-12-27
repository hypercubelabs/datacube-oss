// Dataset projection -> objects with the PRODUCTION snapshot reader (the Python adapter `scan` with PyIceberg and PyArrow) against Polaris and SeaweedFS of VERDADE (job
// armazenamento.yml). The scenarios are test/support/projecao.ts (the same ones that run with the fake ones in PC). Without DATACUBE_POLARIS_ENDPOINT the tests are skipped.
import { realBackend } from '../support/real-backend.ts';
import { defineProjectionScenarios } from '../support/projecao.ts';

defineProjectionScenarios({
  mode: 'real',
  build: realBackend,
  skip: !process.env.DATACUBE_POLARIS_ENDPOINT && 'sem Polaris e SeaweedFS (rode pelo job armazenamento.yml)',
  timeout: 300_000,
});
