// The end-to-end tables in PC: the production code (gateway, Polaris publisher, reader per page, catalog, execution service and dispatcher) against
// S3 and Polaris FALSOS in process, the `stage` adapter and the worker as stuntmen. Run the same scenarios with Polaris, SeaweedFS and the
// Real Python in test/integration/tabelas.test.ts (Job armazenamento.yml).
import { fakeBackend } from '../support/fake-backend.ts';
import { defineScenarios } from '../support/cenarios.ts';

defineScenarios({ mode: 'fake', build: fakeBackend });
