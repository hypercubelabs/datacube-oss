// Small helpers common to catalogue operations.
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { ContractName } from '@datacube/contracts-ts';

/** Validates entry against contract v1; refuses with 400 `invalid_schema` pointing only the field, never the value. */
export function validated<T>(name: ContractName, value: unknown, field: string): T {
  if (!isValid(name, value)) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
  return value as T;
}

export const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/** PostgreSQL Text does not accept NUL: NUL input is 400, never database error (503). */
export function assertNoNul(value: string, field: string): void {
  if (value.includes('\u0000')) throw invalid(field);
}

/** Dataset or Active Version Label: `v1`, `v2`... */
export const versionLabel = (versionNo: number): string => `v${versionNo}`;

export function parseVersionLabel(label: string): number | null {
  const match = /^v([1-9][0-9]{0,8})$/.exec(label);
  return match ? Number(match[1]) : null;
}

/** Revision of the asset as ResourceRef (`r3`) version; distinct from the `vN` label of the dataset versions. */
export const revisionLabel = (revision: number): string => `r${revision}`;

/** Civil date YYYY-MM-DD valid in Gregorian calendar, year 0001 to 9999 (PostgreSQL refuses the year 0000 and outside of it). */
export function isCivilDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day <= days;
}

/** Valid UTC timestamp in `YYYY-MM-DDTHH:MM:SS[.fraction]Z` format, with a valid date and time from 00:00:00 through 23:59:59. */
export function isUtcTimestamp(text: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/.exec(text);
  return match !== null && isCivilDate(match[1]!) && Number(match[2]) <= 23 && Number(match[3]) <= 59 && Number(match[4]) <= 59;
}
