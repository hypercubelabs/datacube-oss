import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogTableInsights} from '../src/components/catalog-table-panels.js';

test('Insights of a unused table shows empty state', () => {
  assert.match(catalogTableInsights(null), /catalog-insights-empty/);
});
