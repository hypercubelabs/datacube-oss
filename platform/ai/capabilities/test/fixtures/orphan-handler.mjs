// This fixture deliberately fails. Running it with node --test must return exit code 1.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildInventory, validateHandlers } from '../../src/catalog.mjs';
import { registeredHandlers } from '../registered-handlers.mjs';
const read = url => JSON.parse(readFileSync(url, 'utf8'));
test('reject a handler registered in Fastify without a matching OpenAPI operation', async () => {
  const pilot = read(new URL('../../pilot.json', import.meta.url));
  const catalog = read(new URL('../../generated/catalog.json', import.meta.url));
  const inventory = buildInventory({
    'openapi.json': read(new URL('../../../../../contracts/v1/openapi.json', import.meta.url)),
    'datacube.schema.json': read(new URL('../../../../../contracts/v1/datacube.schema.json', import.meta.url)),
  });
  const handlers = await registeredHandlers(pilot.reviewedModules, async app => {
    app.get('/v1/catalog-fixture-orphan', async () => ({ deliberatelyFalse: true }));
  });
  validateHandlers(inventory, catalog, pilot, handlers);
});
