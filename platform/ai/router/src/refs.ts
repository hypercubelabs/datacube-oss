import type { ResourceRef } from '@datacube/contracts-ts';

/** Two resource references are the same? Tenant, workspace, type, id and equal version (the version is part of the identity). */
export const sameRef = (a: ResourceRef | null | undefined, b: ResourceRef | null | undefined): boolean =>
  Boolean(a && b) && (['tenantId', 'workspaceId', 'kind', 'id', 'version'] as const).every(key => a![key] === b![key]);
