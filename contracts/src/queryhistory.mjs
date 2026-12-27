import { ref, str, en, arr, int, obj, id, time, nullable, bool } from './common.mjs';

// DAT-63: Read projection. SQL and reference are from the executed version, released
// by the Queries API to each page. Without permission, the entire item exits.
// DAT-263: command types of the Statement filter, in the reference list; the server ranks by the first palavra-chave of SQL.
export const queryHistoryStatementTypes = ['ALTER', 'ANALYZE', 'CALL', 'COPY', 'CREATE', 'DELETE', 'DESCRIBE', 'DROP', 'EXPLAIN', 'GRANT', 'INSERT', 'MERGE', 'OPTIMIZE', 'OTHER', 'REFRESH', 'REPLACE', 'REVOKE', 'SELECT', 'SET', 'SHOW', 'TRUNCATE', 'UPDATE', 'USE'];
// DAT-263: source of the run (Source filter): query saved in Workspace or alert (evaluation and prior warning editor).
export const queryHistorySources = ['query', 'alert'];
const historyStates = ['accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'cancel_requested', 'failed', 'canceled', 'expired'];
const commaList = (values, max) => ({ type: 'string', maxLength: 4096, pattern: `^(${values.join('|')})(,(${values.join('|')})){0,${max - 1}}$` });
export const queryhistory = {
  QueryHistoryItem: obj({
    run: ref('ResourceRef'), query: ref('ResourceRef'), sql: str(100000), subjectId: id,
    status: en(...historyStates),
    createdAt: time, startedAt: nullable(time), finishedAt: nullable(time),
    durationMs: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'From the beginning of the first attempt to the end of the run; null while not measured.' },
    queryName: { ...nullable(str()), description: 'Name of the query file in Workspace (fundacao.assets); null if the query has no file.' },
    rowCount: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Lines of the result recorded in the commit (dados.results), only for those who requested the run; null without result or running from another person.' },
    queueDurationMs: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'From createdAt to the beginning of the first attempt; null if there is no attempt initiated.' },
    compileDurationMs: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Not persisted by the current runtime; null.' },
    executionDurationMs: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Not persisted by the current runtime; null.' },
    resultReadDurationMs: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Not persisted by the current runtime; null.' },
    rowsRead: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Not persisted by the current runtime; null; is not rowCount of the result.' },
    bytesRead: { ...nullable(int(0, Number.MAX_SAFE_INTEGER)), description: 'Not persisted by the current runtime; null.' },
    error: nullable(ref('Problem')),
    from_result_cache: bool,
    cache_origin_statement_id: id,
    computePoolId: { ...nullable(id), description: 'Compute Pool (SQL warehouse) that ran the run, as recorded on the run; the Compute column leads to it.' },
    statementType: { ...en(...queryHistoryStatementTypes), description: 'Type of command by the first palavra-chave of the SQL executed, without comments; WITH, FROM, VALUES and TABLE count as SELECT, DESC as DESCRIBE; OTHER when not recognized.' },
    source: { ...en(...queryHistorySources), description: 'Origin of run: Query (saved query) or alert (evaluation or warning preview).' },
    hasProfile: { ...bool, description: 'DAT-275 (SQL-24): there is Query profile (GET /v1/query-history/{id}/profile) of this run; only for those who requested the run, such as rowCount.' },
    originQuery: { ...nullable(ref('ResourceRef')), description: 'DAT-275 (SQL-04): SQL Editor (Run selected, Run all states): the query saves, in the version from which the excerpt came out, if the person still reads it; queryName is her name. null in the other runs.' },
  }, ['queryName', 'queueDurationMs', 'compileDurationMs', 'executionDurationMs', 'resultReadDurationMs', 'rowsRead', 'bytesRead', 'from_result_cache', 'cache_origin_statement_id', 'computePoolId', 'statementType', 'source', 'hasProfile', 'originQuery']),
  QueryHistoryPage: obj({ items: arr(ref('QueryHistoryItem'), 0, 200), nextCursor: nullable(str(2048)) }),
  // DAT-275 (SQL-24): Query profile as the engine (DuckDB, profiling_mode standard) measured it in execution and the server saved it with run.
  // Operators on a flat list in preorder: each points the parent (null at the root).
  QueryProfileOperator: obj({
    id: int(0, 499), parent: nullable(int(0, 499)), name: str(128),
    timeUs: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'Time spent on the operator himself, in microseconds.' },
    rows: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'Lines coming out of the operator.' },
    rowsScanned: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'Read lines of the table (scans); 0 in the others.' },
    details: { ...arr(obj({ key: str(128), value: str(512) }), 0, 16), description: 'Plan details (table, filters, projections, keys), as the engine describes them.' },
  }),
  QueryProfile: obj({
    runId: id, measuredAt: time,
    totalTimeUs: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'Duration of consultation on the engine in microseconds.' },
    cpuTimeUs: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'CPU time added by operators in microseconds.' },
    rowsReturned: int(0, Number.MAX_SAFE_INTEGER), rowsScanned: int(0, Number.MAX_SAFE_INTEGER),
    peakMemoryBytes: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'Engine buffer memory spike.' },
    truncated: { ...bool, description: 'The plan had more than 500 operators; the first 500, in preorder, are here.' },
    operators: arr(ref('QueryProfileOperator'), 1, 500),
  }),
};

export const queryHistoryParameters = [
  { name: 'status', in: 'query', schema: queryhistory.QueryHistoryItem.properties.status },
  { name: 'user', in: 'query', schema: { type: 'string', enum: ['me', 'all'], default: 'me' }, description: 'I use the session subject; all remains limited by reading the run and the query.' },
  ...['from', 'to'].map(name => ({ name, in: 'query', schema: time, description: `${name === 'from' ? 'inferior inclusivo' : 'superior exclusivo'} createdAt limit, UTC.` })),
  // DAT-263: reference filters applied on the server before the page. Lists are separated by comma.
  { name: 'statuses', in: 'query', schema: commaList(historyStates, historyStates.length), description: 'One or more status (reference status groups several). Junta-se the status if both come.' },
  { name: 'durationMin', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 31536000000 }, description: 'Minimum duration in ms (including); runes without measured duration are out.' },
  { name: 'compute', in: 'query', schema: { type: 'string', maxLength: 4096, pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}(,[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}){0,49}$' }, description: 'Computing pool IDs (SQL warehouse), separated by comma.' },
  { name: 'statementTypes', in: 'query', schema: commaList(queryHistoryStatementTypes, queryHistoryStatementTypes.length), description: 'Types of command (statementType), separated by comma.' },
  { name: 'sources', in: 'query', schema: commaList(queryHistorySources, queryHistorySources.length), description: 'Origins (source), separated by comma.' },
  { name: 'statementId', in: 'query', schema: id, description: 'Exact Run ID (Statement ID).' },
  { name: 'sort', in: 'query', schema: { type: 'string', enum: ['created', 'duration'], default: 'created' }, description: 'created: start of request; duration: duration, runes without last duration.' },
  { name: 'direction', in: 'query', schema: { type: 'string', enum: ['desc', 'asc'], default: 'desc' } },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
  { name: 'cursor', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 2048 }, description: 'Opposing and connecting to the session and filters. Reading is revalidated on each page.' },
];
