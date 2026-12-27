const principal = { kind: 'human', id: 'ana', displayName: 'Ana' };
const grant = { policyId: 'share-ana', principal, level: 'view', operations: ['read'], allowedColumns: [], rowFilterDigest: null, purpose: null, inheritedFrom: null, owner: false, editable: true };
export const permissionExamples = {
  PermissionPrincipal: principal,
  PermissionGrant: grant,
  ItemPermissions: { kind: 'query', id: 'query-1', ownerSubjectId: 'ana', etag: `"${'a'.repeat(64)}"`, grants: [grant] },
  PermissionsRequest: { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'view' }] },
  PrincipalPage: { items: [principal], truncated: false },
};
export const permissionRejected = Object.entries(permissionExamples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } }));
