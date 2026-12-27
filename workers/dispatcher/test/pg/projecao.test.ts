// Dataset projection -> objects with the snapshot reader in flow on PC (DAT-39): the outbox event, found by the system role, triggers the projection of the tenant against S3 and the
// Polaris FALSOS in process. The same scenario runs with the actual Python reader and the real Polaris in test/integration/projecao.test.ts (Job armazenamento.yml).
import { fakeBackend } from '../support/fake-backend.ts';
import { defineProjectionScenarios } from '../support/projecao.ts';

defineProjectionScenarios({ mode: 'fake', build: fakeBackend });
