// V1 (tenantId, subjectId...) contract identifier pattern. Same fundacao.identifier domain pattern on the database.
export const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

export function assertId(label: string, value: unknown): string {
  // Never echoes the value received: it may come from hostile entry.
  if (typeof value !== 'string' || !idPattern.test(value)) throw new TenantContextError(`Invalid ${label}`);
  return value;
}
