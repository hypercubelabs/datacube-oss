// The end-to-end intake in the PC: the production code (intake service, catalog, execution service, gateway, Polaris publisher, dispatcher) with the real function
// (connectors/file/ingest.py) in the worker.py of truth; only S3 and Polaris are the fakes in process and `stage` of PyArrow is the stuntman.
// You need Python (DATACUBE_PYTHON) or the runtime image (DATACUBE_TEST_PYTHON_IMAGE, a disposable container per run; without them, jump.
// The same scenarios (and Parquet sent) run with SeaweedFS, Polaris and PyArrow actually on test/integration/ingestao.test.ts (Job armazenamento.yml).
import { defineIngestionScenarios } from '../support/cenarios-ingestao.ts';
import { fakeBackend } from '../support/fake-backend.ts';

defineIngestionScenarios({ mode: 'fake', build: fakeBackend });
