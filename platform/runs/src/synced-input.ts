// DAT-248 (CAT-16): Synced table reads the Catalog table by SQL runs of the server itself (internal consultations `sample-synced-*`, which no one else can save).
// One SQL run reads the INTEIRA input table (an WHERE or LIMIT does not reduce that). The other queries have the limit of the tables (workers/dispatcher/src/inputs.ts, TABLE_MAX_ROWS and
// TABLE_MAX_BYTES). These runs, identified by the query registered in the run (never by the client request), are on the limit below, fixed on the server: this is what Synced table records in Lakebase.
export const SYNC_INPUT_MAX_ROWS = 50_000;
export const SYNC_INPUT_MAX_BYTES = 6 * 1024 ** 2;
export const syncedQueryPrefix = 'sample-synced-';
export const isSyncedQuery = (queryId: string | null | undefined): boolean => typeof queryId === 'string' && queryId.startsWith(syncedQueryPrefix);
