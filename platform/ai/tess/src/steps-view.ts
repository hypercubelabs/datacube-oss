// DAT-203: Reading the steps of an invocation to the panel time line. Pure: Receives the recorded steps and the list of quotes that can still
// be read by the person and returns what can be shown. Step whose source has been revoked loses the detail (consultation, result, tables), is never invented.
import type { TessMessageStep } from '@datacube/contracts-ts';

export const hiddenDetail = 'Not available';
export const maxSteps = 64;

/** `after` is how many steps the customer already has. The returned item takes only what the person can still see. */
export function visibleSteps(details: readonly TessMessageStep[], readable: ReadonlySet<string>, after: number): { items: TessMessageStep[]; nextAfter: number } {
  const start = Math.max(0, Math.min(after, details.length));
  const items = details.slice(start, start + maxSteps).map((step): TessMessageStep => {
    const used = step.sources ?? [];
    if (used.every(id => readable.has(id))) return step;
    const { table: _table, found: _found, ...rest } = step;
    return { ...rest, sources: used.filter(id => readable.has(id)), input: hiddenDetail, output: hiddenDetail };
  });
  return { items, nextAfter: start + items.length };
}
