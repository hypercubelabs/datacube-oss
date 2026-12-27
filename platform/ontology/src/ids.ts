// Identifiers of ontology. Everything here is pure and deterministic function: the same type and key always give the same object, and the same
// relationship between two objects always gives the same id. This is what makes the projection repeated harmless (it updates, never duplicates).
import { createHash } from 'node:crypto';

/** Object type: starts by letter and has up to 32 characters; no point nor dois-pontos, for `object_id` (`<tipo>:<chave>`) to be unambiguously. */
export const typeIdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
/** Property: simple name (turn jsonb key and column name in filter); contract accepts more, ontology does not. */
export const propertyPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Key that fits literally in the object identifier. Any other (space, bar, accent, long) becomes hash. */
const literalKey = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/;

/**
 * * `order:PED-1001`; key out of the literal pattern turns `order::<40 hex do SHA-256>`. The hash-shaped shape never collides with a
 * literal (the literal key starts by letter or digit, and hash comes after double dois-pontos).
 */
export function objectIdOf(typeId: string, key: string): string {
  return literalKey.test(key) ? `${typeId}:${key}` : `${typeId}::${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 40)}`;
}

/** The type of an object from the id (all before the first `:`); null if the id does not have the form of an object. */
export function typeOfObjectId(objectId: string): string | null {
  const cut = objectId.indexOf(':');
  const typeId = cut < 1 ? '' : objectId.slice(0, cut);
  return typeIdPattern.test(typeId) ? typeId : null;
}

/** Deterministic relation id: the type of relationship and the two objects. */
export function relationIdOf(relationType: string, sourceObjectId: string, targetObjectId: string): string {
  return `rel-${createHash('sha256').update(`${relationType}\n${sourceObjectId}\n${targetObjectId}`, 'utf8').digest('hex').slice(0, 40)}`;
}

/** Version label of type (`v3`) and the reverse path. */
export const typeVersionLabel = (versionNo: number): string => `v${versionNo}`;
export function parseTypeVersion(label: string): number | null {
  const match = /^v([1-9][0-9]{0,8})$/.exec(label);
  return match ? Number(match[1]) : null;
}

/** Review of the object as version of ResourceRef (`r4`), as in the catalogue. */
export const revisionLabel = (revision: number): string => `r${revision}`;
export const datasetVersionLabel = (versionNo: number): string => `v${versionNo}`;
