// Admission of the SQL consultation (DAT-39): what the request needs to respect from the published body of the consultation, in addition to what every run respects.
//   - "only read on declared assets" means any entry is a dataset that the query declares to read (and there is at least one);
//   - the parameters of the request are exactly those of the consultation contract, each with the column type.
// The reading policy of each entry continues to be checked by `resolveTables` (read per dataset) and, in execution, by reading per page.
import type { ExecutionRequest } from '@datacube/contracts-ts';
import { refuse } from './deps.ts';
import type { Outcome } from './deps.ts';
import { parametersMatch } from './profiles.ts';
import type { QueryDefinition } from './profiles.ts';

export function checkQueryRequest(definition: QueryDefinition, request: ExecutionRequest): Outcome<never> | null {
  const declared = new Set(definition.datasets);
  // DAT-102b released the query without table (nothing declared). Query declaring datasets still needs entry: without it the engine reads nothing.
  if ((declared.size > 0 && request.inputs.length < 1) || request.inputs.some(input => input.resource.kind !== 'dataset' || !declared.has(input.resource.id)||
    (definition.datasetRefs?!definition.datasetRefs.some(r=>r.tenantId===input.resource.tenantId&&r.workspaceId===input.resource.workspaceId&&r.id===input.resource.id):input.resource.workspaceId!==request.definition.workspaceId||input.resource.tenantId!==request.definition.tenantId))) {
    return refuse(422, 'capability_unsupported', [{ field: 'body.inputs', reason: 'unsupported' }]);
  }
  if (!parametersMatch(definition.parameters, request.parameters)) return refuse(400, 'invalid_schema', [{ field: 'body.parameters', reason: 'invalid' }]);
  return null;
}
