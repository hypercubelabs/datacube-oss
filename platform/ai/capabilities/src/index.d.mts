export function readCatalog(): unknown;
export function assertCompatible(catalog: unknown, expected: { sourceDigest: string; digest: string }): void;
