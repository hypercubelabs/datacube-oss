import { arr, bool, en, id, int, literal, nullable, obj, ref, str, time } from './common.mjs';

/** Unchangeable history of snapshots and authorized Query History (DAT-69) reading projects. */
export const catalogHistory = {
  DatasetHistoryItem: obj({
    // append/overwrite were not persisted before DAT-69; null preserves this absence rather than inferring by snapshot.
    version: int(1), committedAt: time, operation: nullable(en('create', 'append', 'overwrite', 'schema_change')),
    // The current catalog does not receive snapshot statistics; null is no measurement, never zero.
    actor: id, snapshot: ref('SnapshotRef'), rowCount: nullable(int(0, Number.MAX_SAFE_INTEGER)), byteCount: nullable(int(0, Number.MAX_SAFE_INTEGER)), producerRun: ref('ResourceRef'),
  }),
  DatasetHistoryPage: obj({ items: arr(ref('DatasetHistoryItem'), 0, 200), nextCursor: nullable(str(2048)) }),
  DatasetInsightQuery: obj({ run: ref('ResourceRef'), query: ref('ResourceRef'), subjectId: id, createdAt: time }),
  DatasetInsightUser: obj({ subjectId: id, reads: int(1, Number.MAX_SAFE_INTEGER) }),
  DatasetInsightDay: obj({ date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, reads: int(0, Number.MAX_SAFE_INTEGER) }),
  // Recent queries and users are the first 200 per recency/frequency; dailyReads aggregates all 30-day authorized runs UTC.
  DatasetInsightCount: obj({ resource: ref('ResourceRef'), name: str(4096), queries: int(1, Number.MAX_SAFE_INTEGER) }),
  DatasetInsights: obj({ recentQueries: arr(ref('DatasetInsightQuery'), 0, 200), frequentUsers: arr(ref('DatasetInsightUser'), 0, 200), dailyReads: arr(ref('DatasetInsightDay'), 0, 30), popularity: int(0, 100), truncated: bool,
    windowDays: literal(30), from: time, to: time,
    topUsers: arr(obj({subjectId:id,queries:int(1,Number.MAX_SAFE_INTEGER)}),0,200),
    usage: arr(obj({date:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'},queries:int(0,Number.MAX_SAFE_INTEGER)}),30,30),
    frequentQueries: arr(ref('DatasetInsightCount'),0,200), frequentJoins: arr(ref('DatasetInsightCount'),0,200),
    dashboards: arr(ref('DatasetInsightCount'),0,200), notebooks: arr(ref('DatasetInsightCount'),0,200),
    coverage: obj({source:en('captured_sql'),joinsComplete:bool}),
  }, ['truncated','windowDays','from','to','topUsers','usage','frequentQueries','frequentJoins','dashboards','notebooks','coverage']),
};
