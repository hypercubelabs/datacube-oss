// Reading large queries on pages without joining the result in the heap (DAT-339).
import type { TenantSession } from '@datacube/db';

const pageSize = 5_000;

/**
 * * A page query, per cursor: a single plan, without ordering, and the page fits into the heap. The lines are those of when the cursor opened, even if the loop changes
 * the table. If the user launches, the cursor falls with the transaction (or with the savepoint).
 */
export async function* pages<T extends object>(session: TenantSession, cursor: string, sql: string, values: unknown[]): AsyncGenerator<T[]> {
  await session.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${sql}`, values);
  for (;;) {
    const { rows } = await session.query<T>(`FETCH ${pageSize} FROM ${cursor}`);
    if (rows.length) yield rows;
    if (rows.length < pageSize) break;
  }
  await session.query(`CLOSE ${cursor}`);
}
