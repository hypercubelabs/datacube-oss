import { arr, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

// AIM-02: Document Parsing of Volume files (equivalent to `ai_parse_document` of reference).
// The work reads the files with the caller's reading permission, extracts texto/Markdown per page or block and saves a table in the destination
// chosen by the way of ingestion (one line per element; failed file turns a line with `error`).
const mode = en('auto', 'ocr');
const language = en('auto', 'pt', 'en');
const fileError = en('denied', 'not_found', 'too_large', 'unsupported', 'limit', 'timeout', 'unavailable', 'ocr_unavailable', 'failed');
export const documentParsing = {
  DocumentParsingRequest: obj({ volume: id, paths: arr(str(1024), 1, 50), destination: ref('TableDestination'), mode, language }),
  DocumentParsingFile: obj({ path: str(1024), state: en('parsed', 'partial', 'failed'), elements: int(0, 100000), error: nullable(fileError), incomplete: nullable(en('time budget exceeded', 'text limit exceeded')) }),
  DocumentParsingJob: obj({
    id, volume: id, destination: ref('TableDestination'), mode, language, state: en('queued', 'running', 'succeeded', 'failed'),
    files: arr(ref('DocumentParsingFile'), 0, 50), rows: int(0, 1000000), connectorId: nullable(id), importId: nullable(id),
    error: nullable(en('denied', 'destination_unavailable', 'unavailable', 'failed')), createdAt: time, updatedAt: time, completedAt: nullable(time),
  }),
  DocumentParsingJobPage: obj({ items: arr(ref('DocumentParsingJob'), 0, 100), nextCursor: nullable(str(2048)) }),
};

export const documentParsingEndpoints = [
  ['post', '/v1/document-parsing-jobs', 'tess', 'DocumentParsingJob', 'DocumentParsingRequest'],
  ['get', '/v1/document-parsing-jobs', 'tess', 'DocumentParsingJobPage'],
  ['get', '/v1/document-parsing-jobs/{id}', 'tess', 'DocumentParsingJob'],
];

export function documentParsingOperation(method, path, op) {
  if (!path.startsWith('/v1/document-parsing-jobs')) return;
  op['x-implementation-status'] = 'implemented';
  op.description = 'Document Parsing files from a Volume: PDF, DOCX and PNG/JPEG (OCR) images saw text elements and Markdown in a table of the chosen destination, saved by ingestion. Reading the Volume with the caller\'s permission; file failure does not drop the batch. The work only creates the table when the writing policy of fate allows.';
  if (method === 'get' && path === '/v1/document-parsing-jobs') op.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } });
}
