import type { QueryHistoryItem } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service } from './base.ts';

export interface QueryHistoryFilter extends ListOptions {
  status?: string | undefined;
  /** `me` (server default) or `all`. */
  user?: 'me' | 'all' | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** `w.queryHistory`. */
export class QueryHistoryService extends Service {
  list(filter: QueryHistoryFilter = {}): AsyncGenerator<QueryHistoryItem, void, undefined> {
    return this.paged<QueryHistoryItem>('/v1/query-history', filter, { status: filter.status, user: filter.user, from: filter.from, to: filter.to });
  }
}
