// Cursor of the page lists (connectors, uploads, saved queries and executions): position by (creater, id), from the youngest to the oldest. It is only one position; visibility of each
// item continues to be decided by the policy at each page, so a forged cursor shows nothing that the policy does not show. lives in @datacube/runs because ingestion and consultations already depend on it.
import { Refusal } from '@datacube/contracts-ts';

export interface Position {
  createdAt: Date;
  id: string;
}

export const defaultPageLimit = 50;
export const maxPageLimit = 200;

export function encodeCursor(position: Position): string {
  return Buffer.from(JSON.stringify([position.createdAt.toISOString(), position.id]), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): Position {
  const invalid = new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(parsed[1])) throw invalid;
    const createdAt = new Date(parsed[0]);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== parsed[0]) throw invalid;
    return { createdAt, id: parsed[1] };
  } catch (error) {
    throw error instanceof Refusal ? error : invalid;
  }
}

export function pageLimit(limit: number | undefined): number {
  const value = limit ?? defaultPageLimit;
  if (!Number.isInteger(value) || value < 1 || value > maxPageLimit) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return value;
}

/**
 * * Adds a page of items that the person can see. Search `limit` blocks lines after the cursor and skips what the policy hides (never counts); the returned
 * cursor points to the last line examined. There is `next` when left line without examining or the last search came full (the next page may come empty).
 * List with other order (e.g.: Query History per duration) passes the position itself and `encode` itself.
 */
export async function collectPage<T, P = Position>(
  limit: number, after: P | null, fetch: (after: P | null, size: number) => Promise<T[]>, positionOf: (row: T) => P, visible: (row: T) => Promise<boolean>,
  encode: (position: P) => string = encodeCursor as unknown as (position: P) => string,
): Promise<{ accepted: T[]; next: string | null }> {
  const accepted: T[] = [];
  let cursor = after;
  let exhausted = false;
  let consumed = true;
  for (let block = 0; block < 10 && accepted.length < limit && !exhausted; block += 1) {
    const rows = await fetch(cursor, limit);
    if (rows.length < limit) exhausted = true;
    consumed = true;
    for (const row of rows) {
      if (accepted.length >= limit) {
        consumed = false;
        break;
      }
      cursor = positionOf(row);
      if (await visible(row)) accepted.push(row);
    }
  }
  return { accepted, next: (!consumed || !exhausted) && cursor ? encode(cursor) : null };
}
