// Page by cursor as asynchronous iterator: `for await (const item of w.catalogs.list())`.
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListOptions {
  /** Page size requested from the server (server limits to 200). */
  limit?: number | undefined;
  /** For after this total of items. */
  maxItems?: number | undefined;
}

export const MAX_PAGE_SIZE = 200;

/** Follow `nextCursor` alone. Nothing is requested before the first iteration. */
export async function* paginate<T>(fetchPage: (cursor: string | undefined, limit: number | undefined) => Promise<Page<T>>, options: ListOptions = {}): AsyncGenerator<T, void, undefined> {
  const pageSize = options.limit === undefined ? undefined : Math.min(Math.max(1, Math.floor(options.limit)), MAX_PAGE_SIZE);
  let cursor: string | undefined;
  let count = 0;
  for (;;) {
    const page = await fetchPage(cursor, pageSize);
    for (const item of page.items) {
      if (options.maxItems !== undefined && count >= options.maxItems) return;
      count++;
      yield item;
    }
    if (!page.nextCursor || (options.maxItems !== undefined && count >= options.maxItems)) return;
    cursor = page.nextCursor;
  }
}

/** Put the whole iterator on a list. */
export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}
