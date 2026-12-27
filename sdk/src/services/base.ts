import {sdkText} from '../strings.ts';
import { ConfigError } from '../errors.ts';
import type { HttpClient, HttpMethod, QueryParameters } from '../http.ts';
import { seg } from '../http.ts';
import { paginate } from '../pagination.ts';
import type { ListOptions, Page } from '../pagination.ts';

/** Service base: guard HTTP client and offer what is needed to list and write with If-Match. */
export class Service {
  protected readonly client: HttpClient;
  constructor(client: HttpClient) {
    this.client = client;
  }

  /** Paged list as asynchronous iterator. */
  protected paged<T>(path: string, options: ListOptions | undefined, extraQuery: Record<string, string | undefined> = {}): AsyncGenerator<T, void, undefined> {
    return paginate<T>(async (cursor, limit) => {
      const r = await this.client.request<Page<T>>({ method: 'GET', path, query: { ...extraQuery, cursor, limit } });
      return r.data;
    }, options);
  }

  /** A call that just returns the body. */
  protected async call<T>(method: HttpMethod, path: string, options: CallOptions = {}): Promise<T> {
    return (await this.client.request<T>({ method, path, ...options })).data;
  }

  /** List that the server returns whole in one page (no cursor paths). */
  protected async *items<T>(path: string, query: Record<string, string | number | boolean | undefined> = {}): AsyncGenerator<T, void, undefined> {
    yield* (await this.call<{ items: T[] }>('GET', path, { query })).items;
  }

  /** Writing with If-Match: uses `options.etag` or the current ETag read in `readPath`. */
  protected async guarded<T>(method: HttpMethod, path: string, readPath: string, options: WriteOptions & { body?: unknown; query?: CallOptions['query'] } = {}): Promise<T> {
    const { etag, ...rest } = options;
    return this.call<T>(method, path, { ...rest, etag: await this.resolveEtag(etag, readPath) });
  }

  /** `etag` informed is valid; without it, read the current ETag of `readPath` (documented: the writing uses the revision that SDK just read). */
  protected async resolveEtag(etag: string | undefined, readPath: string, signal?:AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    if (etag) return etag;
    // Without ETag header, several modules return the body review (`etag` or `revision`).
    const r = await this.client.request<{ etag?: unknown; revision?: unknown }>({ method: 'GET', path: readPath,signal });
    const found = r.etag ?? (typeof r.data?.etag === 'string' ? r.data.etag : typeof r.data?.revision === 'number' ? `"${r.data.revision}"` : undefined);
    if (!found) throw new Error(`${sdkText.theServerDidNotReturnAnEtag}${readPath}`);
    return found;
  }
}

/** Write options: explicit If-Match and idempotence key (by default a new one by call). */
export type WriteOptions = { etag?: string | undefined; idempotencyKey?: string | undefined };
export type CallOptions = { query?: QueryParameters | undefined; body?: unknown; etag?: string | undefined; idempotencyKey?: string | undefined };
/** Item type of a page `{ items }`. */
export type Item<P> = P extends { items: (infer I)[] } ? I : never;

/** Split `a.b.c` into `parts` parts not empty. */
export function splitName(fullName: string, parts: number, shape: string): string[] {
  const pieces = fullName.split('.');
  if (pieces.length !== parts || pieces.some(p => p === '')) throw new ConfigError(`${sdkText.invalidName}${fullName}": use ${shape}`);
  return pieces;
}

export { seg };
